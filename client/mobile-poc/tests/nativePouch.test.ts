import assert from "node:assert/strict";
import { test } from "node:test";
import { Capacitor } from "@capacitor/core";
import { inspectNativeSqliteFile } from "../src/db/nativePouch";

type FakeDatabaseState = {
  open: boolean;
  closeCount: number;
  activeTransactions: number;
};
type FakeSqlResult = {
  rows: { length: number; item: (index: number) => Record<string, unknown> };
};
type FakeSqlTransaction = {
  executeSql(
    statement: string,
    values?: unknown[],
    success?: (transaction: FakeSqlTransaction, result: FakeSqlResult) => void,
    failure?: (
      transaction: FakeSqlTransaction,
      error: Error,
    ) => boolean | void,
  ): void;
};
type PendingTransaction = {
  statement: string;
  completeStatement: () => void;
  completeTransaction: () => void;
};

const resultForStatement = (statement: string): FakeSqlResult => {
  const rows = statement.includes("sqlite_master")
    ? [
        { name: "document-store" },
        { name: "by-sequence" },
        { name: "metadata-store" },
      ]
    : statement === "PRAGMA page_count"
      ? [{ page_count: 2 }]
      : statement === "PRAGMA page_size"
        ? [{ page_size: 4096 }]
        : [];
  return { rows: { length: rows.length, item: (index: number) => rows[index] } };
};

const createDatabase = (
  state: FakeDatabaseState,
  onTransaction?: (pending: PendingTransaction) => void,
) => ({
  transaction(
    run: (transaction: FakeSqlTransaction) => void,
    failure?: (error: Error) => void,
    success?: () => void,
  ) {
    if (!state.open) {
      failure?.(new Error("native database was closed"));
      return;
    }
    state.activeTransactions += 1;

    let statement = "";
    let transactionCompleted = false;
    let statementSuccess:
      | ((transaction: FakeSqlTransaction, result: FakeSqlResult) => void)
      | undefined;
    const transaction: FakeSqlTransaction = {
      executeSql(
        sql: string,
        _values?: unknown[],
        onSuccess?: (transaction: FakeSqlTransaction, result: FakeSqlResult) => void,
      ) {
        statement = sql;
        statementSuccess = onSuccess;
      },
    };
    const pending: PendingTransaction = {
      get statement() {
        return statement;
      },
      completeStatement: () =>
        statementSuccess?.(transaction, resultForStatement(statement)),
      completeTransaction: () => {
        if (transactionCompleted) return;
        transactionCompleted = true;
        state.activeTransactions -= 1;
        success?.();
      },
    };
    run(transaction);
    onTransaction?.(pending);
  },
  close(success?: () => void, failure?: (error: Error) => void) {
    state.closeCount += 1;
    if (state.activeTransactions > 0) {
      failure?.(new Error("database cannot be closed while a transaction is in progress"));
      return;
    }
    state.open = false;
    success?.();
  },
});

const withNativeSqlite = async (
  openDatabase: NonNullable<typeof window.sqlitePlugin>["openDatabase"],
  run: () => Promise<void>,
) => {
  const previousGetPlatform = Capacitor.getPlatform;
  const previousIsNativePlatform = Capacitor.isNativePlatform;
  const previousPlugin = window.sqlitePlugin;
  Capacitor.getPlatform = () => "android";
  Capacitor.isNativePlatform = () => true;
  window.sqlitePlugin = { openDatabase };
  try {
    await run();
  } finally {
    Capacitor.getPlatform = previousGetPlatform;
    Capacitor.isNativePlatform = previousIsNativePlatform;
    window.sqlitePlugin = previousPlugin;
  }
};

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

const runOwnedPouchQuery = (database: ReturnType<typeof createDatabase>) =>
  new Promise<void>((resolve, reject) => {
    database.transaction(
      (transaction) => {
        transaction.executeSql(
          "SELECT 1",
          [],
          () => undefined,
          (_tx, error) => {
            reject(error);
            return true;
          },
        );
      },
      reject,
      resolve,
    );
  });

test("native SQL waits for transaction completion before resolving", async () => {
  const name = `native-pouch-transaction-${crypto.randomUUID()}.db`;
  const state = { open: true, closeCount: 0, activeTransactions: 0 };
  const pending: PendingTransaction[] = [];

  await withNativeSqlite(
    () => createDatabase(state, (transaction) => pending.push(transaction)),
    async () => {
      let inspectionSettled = false;
      const inspection = inspectNativeSqliteFile(name).then(
        (result) => {
          inspectionSettled = true;
          return result;
        },
        (error) => {
          inspectionSettled = true;
          throw error;
        },
      );

      assert.equal(pending.length, 1);
      assert.match(pending[0].statement, /sqlite_master/);
      pending[0].completeStatement();
      await nextTurn();
      assert.equal(inspectionSettled, false);
      assert.equal(
        pending.length,
        1,
        "the next SQL statement must wait for this transaction's success callback",
      );

      pending[0].completeTransaction();
      for (const [index, expectedStatement] of [
        "PRAGMA page_count",
        "PRAGMA page_size",
      ].entries()) {
        for (let attempt = 0; pending.length <= index + 1 && attempt < 10; attempt += 1)
          await nextTurn();
        assert.equal(pending[index + 1]?.statement, expectedStatement);
        pending[index + 1].completeStatement();
        await nextTurn();
        assert.equal(inspectionSettled, false);
        assert.equal(pending.length, index + 2);
        pending[index + 1].completeTransaction();
      }

      assert.deepEqual(await inspection, {
        sqliteTables: ["document-store", "by-sequence", "metadata-store"],
        storageBytes: 8192,
      });
      assert.equal(inspectionSettled, true);
    },
  );
});

test("repeated native diagnostics reuse a handle and preserve SQLite verification", async () => {
  const name = `native-pouch-refresh-${crypto.randomUUID()}.db`;
  const state = { open: true, closeCount: 0, activeTransactions: 0 };
  const statements: string[] = [];
  const options: Record<string, unknown>[] = [];
  const immediateDatabase = createDatabase(state, (transaction) => {
    statements.push(transaction.statement);
    queueMicrotask(() => {
      transaction.completeStatement();
      transaction.completeTransaction();
    });
  });

  await withNativeSqlite(
    (openOptions) => {
      options.push(openOptions);
      return immediateDatabase;
    },
    async () => {
      const [first, second] = await Promise.all([
        inspectNativeSqliteFile(name),
        inspectNativeSqliteFile(name),
      ]);

      assert.deepEqual(first, second);
      assert.deepEqual(first.sqliteTables, [
        "document-store",
        "by-sequence",
        "metadata-store",
      ]);
      assert.equal(first.storageBytes, 8192);
      assert.equal(statements.length, 6);
      for (const statement of [
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        "PRAGMA page_count",
        "PRAGMA page_size",
      ]) {
        assert.equal(
          statements.filter((executed) => executed === statement).length,
          2,
          `each refresh must execute ${statement}`,
        );
      }
      assert.equal(options.length, 1, "refreshes should reuse one diagnostic handle");
      assert.deepEqual(options[0], { name, iosDatabaseLocation: "Library" });
      assert.equal("location" in options[0], false);
      assert.equal(state.closeCount, 0);
    },
  );
});

test("diagnostics leave the native database open for its PouchDB owner", async () => {
  const name = `native-pouch-ownership-${crypto.randomUUID()}.db`;
  const state = { open: true, closeCount: 0, activeTransactions: 0 };
  const diagnosticDatabase = createDatabase(state, (transaction) => {
    queueMicrotask(() => {
      transaction.completeStatement();
      transaction.completeTransaction();
    });
  });
  const pendingPouchTransactions: PendingTransaction[] = [];
  const pouchOwnedDatabase = createDatabase(state, (transaction) =>
    pendingPouchTransactions.push(transaction),
  );

  await withNativeSqlite(
    () => diagnosticDatabase,
    async () => {
      const pouchRead = runOwnedPouchQuery(pouchOwnedDatabase);
      assert.equal(state.activeTransactions, 1);
      await inspectNativeSqliteFile(name);

      assert.equal(state.open, true);
      assert.equal(state.closeCount, 0);
      assert.equal(state.activeTransactions, 1);
      assert.equal(pendingPouchTransactions.length, 1);
      pendingPouchTransactions[0].completeStatement();
      pendingPouchTransactions[0].completeTransaction();
      await pouchRead;

      assert.equal(state.open, true);
      assert.equal(state.closeCount, 0);
      assert.equal(state.activeTransactions, 0);
    },
  );
});
