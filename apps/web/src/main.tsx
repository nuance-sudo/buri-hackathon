import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const query = new URLSearchParams(location.search);
const root = createRoot(document.getElementById("root")!);

if (import.meta.env.VITE_TEAM_PREVIEW === "true" || import.meta.env.VITE_PUBLIC_SITE === "true") {
  void import("./PreviewGate").then(({ PreviewGate }) => {
    root.render(<PreviewGate />);
  });
} else if (query.get("copilot") !== "1" &&
    (query.has("copilot") || (import.meta.env.VITE_DEFAULT_CHAT === "true" && !query.has("date")))) {
  void import("./conversation/ConversationMap.js").then(({ ConversationMap }) => root.render(<ConversationMap />));
} else {
  root.render(<App />);
}
