import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const query = new URLSearchParams(location.search);
const root = createRoot(document.getElementById("root")!);

if (import.meta.env.VITE_TEAM_PREVIEW === "true") {
  void import("./PreviewGate").then(({ PreviewGate }) => {
    root.render(<PreviewGate />);
  });
} else if (query.get("copilot") === "chat" ||
    (import.meta.env.VITE_DEFAULT_CHAT === "true" && !query.has("copilot") && !query.has("date"))) {
  void import("./conversation/ConversationMap.js").then(({ ConversationMap }) => root.render(<ConversationMap />));
} else {
  root.render(<App />);
}
