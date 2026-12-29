import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyTheme, getStoredTheme } from "./theme";
import "./styles.css";

applyTheme(getStoredTheme());

// Lock page zoom across the WebView. The LCD artwork editor opts out of the
// multi-touch block with [data-pinch-zoom] so it can handle pinch itself.
document.addEventListener("gesturestart", (event) => event.preventDefault(), { passive: false });
document.addEventListener(
  "touchmove",
  (event) => {
    if (event.touches.length <= 1) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[data-pinch-zoom]")) event.preventDefault();
  },
  { passive: false },
);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
