// Un fichero por página o tema, cada uno con `en` y `es`. El nombre de aquí es el primer
// tramo de la clave: t("measure.title") sale de strings/measure.js.
import * as common from "./strings/common.js";
import * as domain from "./strings/domain.js";
import * as errors from "./strings/errors.js";
import * as glossary from "./strings/glossary.js";
import * as options from "./strings/options.js";
import * as picker from "./strings/picker.js";
import * as shell from "./strings/shell.js";
import * as home from "./strings/home.js";
import * as models from "./strings/models.js";
import * as hub from "./strings/hub.js";
import * as measure from "./strings/measure.js";
import * as compression from "./strings/compression.js";
import * as results from "./strings/results.js";
import * as use from "./strings/use.js";
import * as engines from "./strings/engines.js";
import * as settings from "./strings/settings.js";
import * as help from "./strings/help.js";

const NAMESPACES = {
  common,
  domain,
  errors,
  glossary,
  options,
  picker,
  shell,
  home,
  models,
  hub,
  measure,
  compression,
  results,
  use,
  engines,
  settings,
  help,
};

const pick = (lang) =>
  Object.fromEntries(Object.entries(NAMESPACES).map(([name, mod]) => [name, mod[lang]]));

export const DICTS = { en: pick("en"), es: pick("es") };
