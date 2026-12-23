import React from "react";
import { createRoot } from "react-dom/client";
import App from "./ui/App.jsx";
import "./ui/styles.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .catch((error) => {
        console.error("Service worker registration failed:", error);
      });
  });
}
