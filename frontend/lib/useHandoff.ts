"use client";

import { useCallback, useState } from "react";
import { ApiError, createHandoff } from "./api";
import { assetUrl } from "./assets";

export interface HandoffSheetState {
  open: boolean;
  loading: boolean;
  url: string | null;
  expiresAt: string | null;
  error: string | null;
}

const CLOSED: HandoffSheetState = {
  open: false,
  loading: false,
  url: null,
  expiresAt: null,
  error: null,
};

export function buildPatientHandoffUrl(token: string): string {
  const patientPath = assetUrl("/patient/");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${patientPath}?handoff=${encodeURIComponent(token)}`;
}

export function handoffErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (
      error.code === "backend_required" ||
      error.code === "network_error" ||
      error.network
    ) {
      return "Phone hand-off needs the CueDose backend. Connect it and try again.";
    }
    return error.message || "Could not create the hand-off link.";
  }
  return error instanceof Error ? error.message : "Could not create the hand-off link.";
}

export function useHandoff() {
  const [state, setState] = useState<HandoffSheetState>(CLOSED);

  const openHandoff = useCallback(async (prescriptionId: string) => {
    setState({ open: true, loading: true, url: null, expiresAt: null, error: null });
    try {
      const result = await createHandoff(prescriptionId);
      setState({
        open: true,
        loading: false,
        url: buildPatientHandoffUrl(result.token),
        expiresAt: result.expires_at,
        error: null,
      });
    } catch (error) {
      setState({
        open: true,
        loading: false,
        url: null,
        expiresAt: null,
        error: handoffErrorMessage(error),
      });
    }
  }, []);

  const showHandoffError = useCallback((message: string) => {
    setState({ open: true, loading: false, url: null, expiresAt: null, error: message });
  }, []);

  const closeHandoff = useCallback(() => {
    setState((current) => ({ ...current, open: false }));
  }, []);

  return { ...state, openHandoff, showHandoffError, closeHandoff };
}
