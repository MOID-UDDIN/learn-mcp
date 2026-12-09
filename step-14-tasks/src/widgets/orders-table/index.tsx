import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OrdersTable } from "./OrdersTable";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
