import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import { I18nProvider } from "./i18n/index.jsx";
import { ModulesProvider } from "./modules.jsx";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <I18nProvider>
      <ModulesProvider>
        <App />
      </ModulesProvider>
    </I18nProvider>
  </React.StrictMode>
);
