import fs from "node:fs/promises";
import path from "node:path";

// In the test CLI only, hold the first web directory swap until a request observes the gap.
const { rename, realpath } = fs;
const web = path.resolve("output", "web");
const page = path.join(web, "intro.html");
let firstSwap = true;
let resume;

fs.rename = async (from, to) => {
  await rename(from, to);
  if (from !== web || !firstSwap) return;
  firstSwap = false;
  await new Promise(resolve => {
    resume = resolve;
    process.once("SIGTERM", resolve);
    // The next request must start after the rename AND after the release hook is armed.
    console.log("[fixture] web swap paused");
  });
  process.off("SIGTERM", resume);
  resume = undefined;
};

fs.realpath = async (file, ...options) => {
  try {
    return await realpath(file, ...options);
  } catch (error) {
    if (resume && file === page && error.code === "ENOENT") resume();
    throw error;
  }
};
