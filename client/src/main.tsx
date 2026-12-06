import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

// Standalone entry: a plain React Query client and a #root mount point.
// The compiled Tailwind stylesheet is linked from index.html instead of
// being imported here, so the bundler never has to process CSS.

const queryClient = new QueryClient();

const rootEl = document.querySelector<HTMLElement>("#root");
if (!rootEl) {
  throw new Error("missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
