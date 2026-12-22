// Lecturas propias de Modelos, montadas sobre las comunes.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.js";
import { DEFAULT_COMPAT } from "../../lib/domain.js";
import { catalogRows, mergeExperts } from "../../lib/catalog.js";
import { keys, useCompat } from "../../state/queries.js";

// Cualquier número mayor que las capas del modelo significa «todos los expertos».
const ALL_EXPERTS = 1000;

/*
  El catálogo con su veredicto. Se piden dos listados porque InferBench reparte solo los
  expertos de un MoE con la RAM, y el cálculo por defecto del backend no lo tiene en cuenta.
*/
export function useCatalog({ engine = "llamacpp", quant, kvCache, contextLen, experts = true } = {}) {
  const params = {
    engine,
    quant: quant ?? DEFAULT_COMPAT.quant,
    kvCache: kvCache ?? DEFAULT_COMPAT.kvCache,
    contextLen: contextLen ?? DEFAULT_COMPAT.contextLen,
  };
  const split = engine === "llamacpp" && experts;
  const plain = useCompat(params);
  const offloaded = useCompat({ ...params, moeOffload: ALL_EXPERTS }, { enabled: split });
  const extra = split ? offloaded.data : null;
  const waiting = split && !offloaded.data && !offloaded.error;
  const data = useMemo(
    () => (plain.data && !waiting ? catalogRows(mergeExperts(plain.data, extra), engine) : undefined),
    [plain.data, extra, waiting, engine],
  );
  return { ...plain, data };
}

/*
  La mejor configuración de cada modelo sin bajar de la calidad recomendada (`low`: bajando lo
  que haga falta). Todas, no solo las primeras: la ficha busca aquí la de su modelo.
*/
export const useBestConfigs = ({ low = false } = {}) =>
  useQuery({
    queryKey: [...keys.recommendations, { all: true, low }],
    queryFn: () => api.recommendations({ top: 500, qualityFloor: !low }),
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });
