// Modelos de Hugging Face: buscar, abrir uno (queda guardado) y quitarlo de la lista.
import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api } from "../api/client.js";
import { HUB_SIZES, isHubId, repoOfHubId } from "../lib/hub.js";
import { keys, queryClient, useModel } from "./queries.js";

const TYPING_MS = 400;

// El valor, cuando lleva un momento sin cambiar: una petición por búsqueda y no por letra.
function useSettled(value) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export function useHubSearch({ query = "", sort = "trending", size = "" }, { enabled = true } = {}) {
  const text = useSettled(query.trim());
  const { min, max } = HUB_SIZES[size] ?? {};
  return useInfiniteQuery({
    queryKey: keys.hubSearch({ text, sort, size }),
    queryFn: ({ pageParam, signal }) => api.hubSearch({ q: text, sort, min, max, cursor: pageParam }, signal),
    initialPageParam: null,
    getNextPageParam: (last) => last.next,
    enabled,
    staleTime: 600_000,
  });
}

function refreshLists() {
  queryClient.invalidateQueries({ queryKey: ["compat"] });
}

// Lee el repositorio y lo guarda. Desde aquí es un modelo más: se mide y se usa igual.
export async function openHubModel(repo) {
  const model = await api.hubAdd(repo);
  queryClient.setQueryData(keys.models, (list) =>
    list && [...list.filter((m) => m.id !== model.id), model],
  );
  // Sin la lista cargada no hay dónde añadirlo: se pide entera.
  if (!queryClient.getQueryData(keys.models)) await queryClient.fetchQuery({ queryKey: keys.models, queryFn: api.models });
  refreshLists();
  return model;
}

export async function removeHubModel(model) {
  await api.hubRemove(model.id);
  queryClient.removeQueries({ queryKey: keys.hubModel(model.id) });
  queryClient.setQueryData(keys.models, (list) => list?.filter((m) => m.id !== model.id));
  refreshLists();
}

/*
  Un modelo por su id, esté en el catálogo, guardado o solo en Hugging Face: así un enlace a una
  ficha funciona aunque ese modelo no se haya abierto nunca en este equipo.
*/
export function useAnyModel(modelId) {
  const known = useModel(modelId);
  const missing = known.isSuccess && !known.data && isHubId(modelId);
  const opened = useQuery({
    queryKey: keys.hubModel(modelId),
    queryFn: () => openHubModel(repoOfHubId(modelId)),
    enabled: missing,
    staleTime: Infinity,
    retry: false,
  });
  if (!missing) return { ...known, reading: false };
  return { data: opened.data, isPending: opened.isPending, error: opened.error, refetch: opened.refetch, reading: true };
}
