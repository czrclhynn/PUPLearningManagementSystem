import { useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "../../app/api";
import type { PageResult } from "./types";

export const PAGE_SIZE = 20;

export function useDebounced<T>(value: T, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

type Loaded<T> = { key: string; result?: PageResult<T>; error: string };

/** Loads one page of an admin list. Empty filter values are omitted from the query. */
export function usePaged<T>(
  path: string,
  filters: Record<string, string>,
  page: number,
  refreshKey: number,
  onSessionExpired: () => void,
) {
  const [loaded, setLoaded] = useState<Loaded<T>>();
  const filterKey = JSON.stringify(filters);
  const requestKey = `${path}|${filterKey}|${page}|${refreshKey}`;

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(JSON.parse(filterKey) as Record<string, string>)) {
      if (value) query.set(key, value);
    }
    query.set("page", String(page));
    query.set("pageSize", String(PAGE_SIZE));
    api<PageResult<T>>(`${path}?${query}`, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, result, error: "" });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionExpired();
        else
          setLoaded((previous) => ({
            ...previous,
            key: requestKey,
            error: errorMessage(failure),
          }));
      });
    return () => controller.abort();
  }, [path, filterKey, page, requestKey, onSessionExpired]);

  const current = loaded?.key === requestKey;
  return {
    result: loaded?.result,
    loading: !current,
    error: loaded && current ? loaded.error : "",
  };
}
