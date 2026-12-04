import { useNavigate, useLocation } from "react-router-dom";
import HomeToolbarMenu from "../components/HomeToolbarMenu/HomeToolbarMenu";
import CreateItem from "../containers/CreateItem/CreateItem";
import Songs from "../containers/Songs/Songs";
import { useDispatch } from "../hooks";
import { resetCreateItem } from "../store/createItemSlice";

const SongLibrary = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const isCreating = location.pathname === "/song-library/create";

  const returnToLibrary = () => {
    dispatch(resetCreateItem());
    navigate("/song-library", { replace: true });
  };

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-homepage-canvas text-white">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-gray-700 px-2 sm:px-4">
        <HomeToolbarMenu />
        <h1 className="min-w-0 flex-1 truncate text-center text-base font-semibold sm:text-lg">
          Song Library
        </h1>
        <span aria-hidden className="w-[4.5rem] shrink-0" />
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-2 pb-3 pt-2 sm:px-4">
        {isCreating ? (
          <CreateItem
            variant="embedded"
            embeddedType="song"
            onCancel={returnToLibrary}
            onCreated={() => navigate("/song-library", { replace: true })}
          />
        ) : (
          <Songs
            usageContext="standalone-song-library"
            onCreateNew={() => navigate("/song-library/create")}
            onCreateFromExternal={() => navigate("/song-library/create")}
          />
        )}
      </div>
    </main>
  );
};

export default SongLibrary;
