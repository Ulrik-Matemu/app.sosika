import { useCallback, useEffect, useState } from "react";
import { getConfig, type DeliveryConfig } from "../../services/deliveryApi";

// Kept for a minute so moving between screens doesn't ask again. A failure is never kept.
let cached: { at: number; request: Promise<DeliveryConfig> } | null = null;

function fetchConfig() {
  if (!cached || Date.now() - cached.at > 60_000) {
    const request = getConfig();
    cached = { at: Date.now(), request };
    request.catch(() => (cached = null));
  }
  return cached.request;
}

/** `config` stays null until it has been read; `failed` when it couldn't be. */
export function useConfig() {
  const [state, setState] = useState<{ config: DeliveryConfig | null; failed: boolean }>({ config: null, failed: false });
  const load = useCallback(() => {
    setState({ config: null, failed: false });
    fetchConfig().then(
      (config) => setState({ config, failed: false }),
      () => setState({ config: null, failed: true })
    );
  }, []);
  useEffect(load, [load]);
  return { ...state, retry: load };
}
