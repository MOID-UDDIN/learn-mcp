import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SalesChart } from "./SalesChart";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
