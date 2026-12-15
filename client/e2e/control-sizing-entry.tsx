import React from "react";
import { Check } from "lucide-react";
import { createRoot } from "react-dom/client";
import Button from "@/components/Button/Button";
import Checkbox from "@/components/Checkbox/Checkbox";
import SearchInput from "@/components/Input/SearchInput";
import RadioButton, { RadioGroup } from "@/components/RadioButton/RadioButton";
import Select from "@/components/Select/Select";
import Toggle from "@/components/Toggle/Toggle";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/DropdownMenu";
import { Tabs, TabsContent, TabsList, TabsTrigger, lineTabsListShellClassName, lineTabsTriggerClassName } from "@/components/ui/tabs";
import Input from "@/components/ui/Input";
import UiButton from "@/components/ui/Button";
import "@/index.css";

function ControlSizingFixture() {
  const [query, setQuery] = React.useState("grace");
  const [selected, setSelected] = React.useState("songs");
  const [checked, setChecked] = React.useState(false);
  const [radio, setRadio] = React.useState("morning");
  const [enabled, setEnabled] = React.useState(false);
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 bg-gray-900 p-5 text-white">
      <h1 className="text-lg font-semibold">Shared control sizing</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Button>Save</Button>
        <Button svg={Check}>Save with icon</Button>
        <Button controlSize="prominent">Continue</Button>
        <Button svg={undefined} aria-label="Compact action" className="size-8 justify-center p-0" />
        <UiButton>Primitive action</UiButton>
        <UiButton><Check aria-hidden="true" />Primitive icon</UiButton>
        <UiButton size="icon" aria-label="Primitive icon action" />
      </div>
      <Input aria-label="Name" value="Amazing Grace" readOnly />
      <Select
        label="Library"
        value={selected}
        onChange={setSelected}
        options={[{ value: "songs", label: "Songs" }, { value: "resources", label: "Resources" }]}
      />
      <SearchInput label="Search songs" value={query} onChange={setQuery} />
      <Tabs defaultValue="lyrics">
        <TabsList variant="line" className={lineTabsListShellClassName} aria-label="Song sections">
          <TabsTrigger value="lyrics" className={lineTabsTriggerClassName}>Lyrics</TabsTrigger>
          <TabsTrigger value="resources" className={lineTabsTriggerClassName}>Resources</TabsTrigger>
          <TabsTrigger value="details" className={lineTabsTriggerClassName}>Details</TabsTrigger>
        </TabsList>
        <TabsContent value="lyrics">Lyrics panel</TabsContent>
        <TabsContent value="resources">Resources panel</TabsContent>
        <TabsContent value="details">Details panel</TabsContent>
      </Tabs>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="tertiary">Actions</Button></DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>Open</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <Checkbox label="Enable selection" checked={checked} onCheckedChange={setChecked} />
      <RadioGroup value={radio} onValueChange={setRadio} aria-label="Service time">
        <RadioButton optionValue="morning" label="Morning service" />
      </RadioGroup>
      <Toggle label="Show clock" value={enabled} onChange={setEnabled} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<ControlSizingFixture />);
