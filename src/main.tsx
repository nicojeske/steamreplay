import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { followTheme, useUi } from "./state/ui";
import { followWindow } from "./state/windowFit";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/ui.css";
import "./styles/frame.css";
import "./styles/topbar.css";
import "./styles/library.css";
import "./styles/player.css";
import "./styles/tracks.css";
import "./styles/timeline.css";
import "./styles/moments.css";
import "./styles/highlights.css";
import "./styles/export.css";
import "./styles/jobs.css";
import "./styles/statusbar.css";
import "./styles/dialogs.css";
import "./styles/people.css";
import "./styles/clipEditor.css";

// Before the first render, so a light theme does not flash dark and no panel jumps.
followTheme();
// PROTOTYPE: starts silent, M turns the sound on.
useUi.getState().set({ muted: true });
followWindow();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
