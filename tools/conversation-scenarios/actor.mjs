import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function observation(role, goal, { text, controls }, remaining) {
  return { role, goal, screen: { text, controls }, remaining };
}

export function liveActor() {
  const env = { PATH: process.env.PATH, PYTHONUTF8: "1", AWS_EC2_METADATA_DISABLED: "true" };
  if (process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI) {
    env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI = process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
    env.AWS_CONFIG_FILE = env.AWS_SHARED_CREDENTIALS_FILE = "/dev/null";
  }
  else if (process.env.SCENARIO_PROFILE) env.AWS_PROFILE = process.env.SCENARIO_PROFILE;
  else throw Error("Set SCENARIO_PROFILE or use Studio container credentials");
  const child = spawn(".actor-venv/bin/python", ["tools/conversation-scenarios/actor.py", "--live"],
    { env, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let error;
  child.on("error", e => error = e);
  child.stdin.on("error", e => error = e);
  return {
    async next(input) {
      child.stdin.write(JSON.stringify(input) + "\n");
      const timer = setTimeout(() => child.kill(), 150000);
      try {
        const { value, done } = await lines.next();
        if (done) throw error ?? Error("ActorSimulator stopped before returning an action");
        return JSON.parse(value);
      } finally { clearTimeout(timer); }
    },
    close: () => child.kill(),
  };
}
