import { lazy } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider, useT } from "./i18n/index.jsx";
import { Shell } from "./layout/Shell.jsx";
import { BenchmarkProvider } from "./state/benchmark.jsx";
import { ConnectionProvider } from "./state/connection.jsx";
import { InstallsProvider } from "./state/installs.jsx";
import { ModulesProvider } from "./state/modules.jsx";
import { QualityProvider } from "./state/quality.jsx";
import { ThemeProvider } from "./state/prefs.jsx";
import { queryClient } from "./state/queries.js";
import { Button, ConfirmProvider, Page, ToastProvider, TooltipProvider } from "./ui/index.js";

const HomePage = lazy(() => import("./pages/home/HomePage.jsx"));
const ExplorePage = lazy(() => import("./pages/models/ExplorePage.jsx"));
const HubPage = lazy(() => import("./pages/models/HubPage.jsx"));
const LocalPage = lazy(() => import("./pages/models/LocalPage.jsx"));
const StrongestPage = lazy(() => import("./pages/models/StrongestPage.jsx"));
const ModelPage = lazy(() => import("./pages/models/ModelPage.jsx"));
const MeasurePage = lazy(() => import("./pages/measure/MeasurePage.jsx"));
const LivePage = lazy(() => import("./pages/measure/LivePage.jsx"));
const CompressionPage = lazy(() => import("./pages/measure/CompressionPage.jsx"));
const ResultsPage = lazy(() => import("./pages/results/ResultsPage.jsx"));
const RunPage = lazy(() => import("./pages/results/RunPage.jsx"));
const ComparePage = lazy(() => import("./pages/results/ComparePage.jsx"));
const UsePage = lazy(() => import("./pages/use/UsePage.jsx"));
const ConnectPage = lazy(() => import("./pages/use/ConnectPage.jsx"));
const EnginesPage = lazy(() => import("./pages/engines/EnginesPage.jsx"));
const SettingsPage = lazy(() => import("./pages/settings/SettingsPage.jsx"));
const HelpPage = lazy(() => import("./pages/help/HelpPage.jsx"));

function NotFound() {
  const t = useT();
  return (
    <Page
      title={t("shell.notFound.title")}
      actions={
        <Button variant="primary" to="/">
          {t("shell.notFound.action")}
        </Button>
      }
    />
  );
}

// Cada pantalla tiene su dirección: se puede volver atrás, y una página abre otra con lo que
// necesita en la propia dirección (/measure?model=…).
function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<HomePage />} />
        <Route path="models" element={<ExplorePage />} />
        <Route path="models/hub" element={<HubPage />} />
        <Route path="models/local" element={<LocalPage />} />
        <Route path="models/strongest" element={<StrongestPage />} />
        <Route path="models/m/:id" element={<ModelPage />} />
        <Route path="measure" element={<MeasurePage />} />
        <Route path="measure/live" element={<LivePage />} />
        <Route path="measure/compression" element={<CompressionPage />} />
        <Route path="results" element={<ResultsPage />} />
        <Route path="results/compare" element={<ComparePage />} />
        <Route path="results/:id" element={<RunPage />} />
        <Route path="use" element={<UsePage />} />
        <Route path="use/connect" element={<ConnectPage />} />
        <Route path="engines" element={<EnginesPage />} />
        <Route path="settings" element={<Navigate to="/settings/general" replace />} />
        <Route path="settings/:section" element={<SettingsPage />} />
        <Route path="help" element={<HelpPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

const PROVIDERS = [
  I18nProvider,
  ThemeProvider,
  HashRouter,
  TooltipProvider,
  ToastProvider,
  ConfirmProvider,
  ConnectionProvider,
  ModulesProvider,
  BenchmarkProvider,
  QualityProvider,
  InstallsProvider,
];

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      {PROVIDERS.reduceRight((children, Provider) => <Provider>{children}</Provider>, <AppRoutes />)}
    </QueryClientProvider>
  );
}
