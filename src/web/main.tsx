import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ErrorBoundary } from "./components.js";
import { installNavigation } from "./navigation.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element.");

// Must run before the app mounts: its history listener has to be first so it
// can hold back a Back/Forward that would discard unsaved input.
installNavigation();

createRoot(root).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
