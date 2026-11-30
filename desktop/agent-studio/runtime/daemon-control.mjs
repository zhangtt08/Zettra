// Private stdin belongs to the desktop host. Reuse the CLI's own shutdown path.
import { createInterface } from "node:readline";
const input = createInterface({ input: process.stdin });
let stopping = false;
const stop = () => { if (!stopping) { stopping = true; process.emit("SIGINT"); } };
input.on("line", (line) => {
  if (line === "agent-studio:stop") stop();
});
input.on("close", stop);
input.on("error", stop);
