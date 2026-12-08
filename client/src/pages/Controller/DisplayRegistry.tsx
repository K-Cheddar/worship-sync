import Button from "../../components/Button/Button";
import DisplayOutputsPanel from "../../containers/TransmitHandler/DisplayOutputsPanel";

const DisplayRegistry = () => (
  <div className="preferences-container scrollbar-variable flex h-full w-full flex-col items-center overflow-y-auto px-4 py-2">
    <h2 className="mb-2 text-center text-2xl font-semibold">
      Church display registry
    </h2>
    <p className="mb-3 max-w-xl text-center text-sm text-gray-300">
      Manage unassigned displays and pull displays here. Configure assigned
      displays from their controller.
    </p>
    <Button
      component="link"
      to="/controller/displays"
      variant="tertiary"
      className="mb-3"
    >
      Back to Presentation displays
    </Button>
    <DisplayOutputsPanel scope="registry" />
  </div>
);

export default DisplayRegistry;
