import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export const styles = {
  conversation: "自分の言葉で質問しながら調べることを好む利用者です。最初は会話欄から自然な質問を送り、その後も会話を中心に必要な情報を集めます。",
  ui: "画面を操作しながら調べることを好む利用者です。地図、カード、グラフを見て、目的に役立つ操作を優先します。必要に応じて質問もします。",
  mixed: "自然言語での質問と画面操作を併用する利用者です。その時点の目的に合った使いやすい操作を自分で選びます。",
  beginner: "このアプリを初めて使う利用者です。専門用語や機能について十分な知識がなく、普段の言葉で疑問を伝えます。案内や表示を読んで使い方を理解します。",
  explore: "表示を見て新たな疑問を持ち、続けて調べることを好む利用者です。気づいた点を質問や画面操作で確かめ、目的が更新されたら調べ方も見直します。",
};

export function observation(role, goal, { text, controls }, remaining, feedback) {
  return { role, goal, screen: { text, controls }, remaining,
    ...(feedback === undefined ? {} : { feedback }) };
}

export function liveActor(approvedProfile) {
  const env = { PATH: process.env.PATH, PYTHONUTF8: "1", AWS_EC2_METADATA_DISABLED: "true" };
  if (approvedProfile) env.AWS_PROFILE = approvedProfile;
  else if (process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI) {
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
