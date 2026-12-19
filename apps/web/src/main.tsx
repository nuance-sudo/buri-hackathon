import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);

if (import.meta.env.VITE_TEAM_PREVIEW === "true") {
  void import("./PreviewGate").then(({ PreviewGate }) => {
    root.render(<PreviewGate><App /></PreviewGate>);
  });
} else if (new URLSearchParams(location.search).get("copilot") === "chat") {
  void import("./conversation/ConversationMap.js").then(({ ConversationMap }) => root.render(<ConversationMap />));
} else {
  root.render(<App />);
}
