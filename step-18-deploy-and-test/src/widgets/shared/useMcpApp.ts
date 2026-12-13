import { useCallback, useEffect, useRef, useState } from "react";
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";

export interface ToolResultShape<T = Record<string, unknown>> {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: T;
  isError?: boolean;
}

export function extractToolPayload<T>(result: ToolResultShape<T> | null | undefined): T | null {
  if (!result) return null;
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return result.structuredContent;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function extractToolError(result: ToolResultShape<unknown> | null | undefined): string | null {
  if (!result?.isError) return null;
  const text = result.content?.find((c) => c.type === "text")?.text;
  return text || "The tool returned an error.";
}

function applyHostContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.classList.toggle("dark", ctx.theme === "dark");
    document.documentElement.setAttribute("data-theme", ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
  if (ctx.safeAreaInsets) {
    const root = document.documentElement.style;
    root.setProperty("--safe-top", `${ctx.safeAreaInsets.top}px`);
    root.setProperty("--safe-right", `${ctx.safeAreaInsets.right}px`);
    root.setProperty("--safe-bottom", `${ctx.safeAreaInsets.bottom}px`);
    root.setProperty("--safe-left", `${ctx.safeAreaInsets.left}px`);
  }
}

export function useMcpApp<T>(widgetName: string) {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [data, setData] = useState<T | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const app = new App({ name: widgetName, version: "0.1.0" }, {}, { autoResize: true });
    appRef.current = app;

    app.ontoolresult = (result) => {
      const shape = result as unknown as ToolResultShape<T>;
      const err = extractToolError(shape);
      if (err) {
        setToolError(err);
        return;
      }
      const parsed = extractToolPayload<T>(shape);
      if (parsed !== null) {
        setToolError(null);
        setData(parsed);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      applyHostContext(ctx);
    };

    let cancelled = false;
    app
      .connect()
      .then(() => {
        if (cancelled) return;
        setConnected(true);
        applyHostContext(app.getHostContext());
      })
      .catch((err) => {
        if (cancelled) return;
        setToolError(err instanceof Error ? err.message : "Failed to connect to MCP host.");
      });

    return () => {
      cancelled = true;
    };
  }, [widgetName]);

  const callTool = useCallback(
    async <R = T>(name: string, args: Record<string, unknown>, displayError = true): Promise<{ data: R | null; error: string | null }> => {
      const app = appRef.current;
      if (!app) return { data: null, error: "Widget is not connected to host." };
      setLoading(true);
      setToolError(null);
      try {
        const res = (await app.callServerTool({ name, arguments: args })) as unknown as ToolResultShape<R>;
        const err = extractToolError(res);
        if (err) {
          if (displayError) setToolError(err);
          return { data: null, error: err };
        }
        const parsed = extractToolPayload<R>(res);
        return { data: parsed, error: null };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Tool call failed.";
        if (displayError) setToolError(msg);
        return { data: null, error: msg };
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const updateModelContext = useCallback(async (text: string) => {
    const app = appRef.current;
    if (!app) return;
    try {
      await app.updateModelContext({ content: [{ type: "text", text }] });
    } catch {
      // Optional host capability; ignore if unsupported
    }
  }, []);

  return {
    app: appRef,
    connected,
    data,
    setData,
    toolError,
    setToolError,
    loading,
    callTool,
    updateModelContext,
  };
}
