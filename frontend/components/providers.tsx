"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type Mode = "text" | "zero";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface ModeContextValue {
  mode: Mode;
  isZeroRoute: boolean;
  enterZeroText: () => void;
  enterTextMode: () => void;
}

interface InstallContextValue {
  available: boolean;
  installed: boolean;
  isIOS: boolean;
  guideOpen: boolean;
  guideMode: "ios" | "generic";
  requestInstall: () => Promise<void>;
  closeGuide: () => void;
}

const ModeContext = createContext<ModeContextValue | null>(null);
const InstallContext = createContext<InstallContextValue | null>(null);

const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

function normalizeLogicalPath(rawPath: string | null): string {
  let path = rawPath || "/";
  if (BASE_PATH && path.startsWith(BASE_PATH)) {
    path = path.slice(BASE_PATH.length) || "/";
  }
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "");
  return path || "/";
}

export function useMode(): ModeContextValue {
  const ctx = useContext(ModeContext);
  if (!ctx) throw new Error("useMode must be used inside Providers");
  return ctx;
}

export function useInstall(): InstallContextValue {
  const ctx = useContext(InstallContext);
  if (!ctx) throw new Error("useInstall must be used inside Providers");
  return ctx;
}

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  const rawPath = usePathname();
  const logicalPath = normalizeLogicalPath(rawPath);
  const isZeroRoute = logicalPath === "/patient" || logicalPath.startsWith("/patient/");

  const [mode, setMode] = useState<Mode>(isZeroRoute ? "zero" : "text");
  const lastTextPathRef = useRef<string>(logicalPath === "/" || logicalPath === "/setup" ? logicalPath : "/");

  // Keep the DOM guard + mode state aligned with the route (back/forward included).
  useEffect(() => {
    const html = document.documentElement;
    if (isZeroRoute) {
      html.dataset.mode = "zero";
      setMode("zero");
    } else {
      delete html.dataset.mode;
      setMode("text");
      if (logicalPath === "/" || logicalPath === "/setup") {
        lastTextPathRef.current = logicalPath;
      }
    }
  }, [isZeroRoute, logicalPath]);

  const enterZeroText = useCallback(() => {
    // Hide text synchronously before the route transition completes.
    document.documentElement.dataset.mode = "zero";
    setMode("zero");
    router.push("/patient");
  }, [router]);

  const enterTextMode = useCallback(() => {
    delete document.documentElement.dataset.mode;
    setMode("text");
    router.push(lastTextPathRef.current || "/");
  }, [router]);

  // --------------------------------------------------------------- install PWA
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideMode, setGuideMode] = useState<"ios" | "generic">("generic");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const nav = window.navigator as Navigator & { standalone?: boolean };
    const standalone =
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(display-mode: standalone)").matches) ||
      nav.standalone === true;
    setInstalled(standalone);

    const ua = nav.userAgent || "";
    const ios =
      /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && "ontouchend" in document);
    setIsIOS(ios);
    if (standalone) setGuideOpen(false);

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setGuideOpen(false);
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  const requestInstall = useCallback(async () => {
    if (installed) return;
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        try {
          await deferredPrompt.userChoice;
        } catch {
          // userChoice rejection is non-fatal
        }
      } catch {
        // Some browsers reject prompt() if already shown; show the visual guide instead.
        setGuideMode(isIOS ? "ios" : "generic");
        setGuideOpen(true);
      } finally {
        setDeferredPrompt(null);
      }
      return;
    }
    setGuideMode(isIOS ? "ios" : "generic");
    setGuideOpen(true);
  }, [deferredPrompt, installed, isIOS]);

  const closeGuide = useCallback(() => setGuideOpen(false), []);

  // ------------------------------------------------------------ service worker
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const scope = `${BASE_PATH}/`;
    const register = () => {
      navigator.serviceWorker.register(`${BASE_PATH}/sw.js`, { scope }).catch(() => undefined);
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);

  const modeValue = useMemo<ModeContextValue>(
    () => ({ mode, isZeroRoute, enterZeroText, enterTextMode }),
    [mode, isZeroRoute, enterZeroText, enterTextMode],
  );

  const installValue = useMemo<InstallContextValue>(
    () => ({
      available: Boolean(deferredPrompt),
      installed,
      isIOS,
      guideOpen,
      guideMode,
      requestInstall,
      closeGuide,
    }),
    [deferredPrompt, installed, isIOS, guideOpen, guideMode, requestInstall, closeGuide],
  );

  return (
    <ModeContext.Provider value={modeValue}>
      <InstallContext.Provider value={installValue}>{children}</InstallContext.Provider>
    </ModeContext.Provider>
  );
}
