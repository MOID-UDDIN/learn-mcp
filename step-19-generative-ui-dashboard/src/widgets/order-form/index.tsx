import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OrderForm } from "./OrderForm";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
