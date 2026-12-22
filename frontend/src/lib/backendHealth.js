// Estado de la conexión con el backend, como función pura.
//
// `epoch` sube cada vez que el backend pasa de no contestar a contestar. Va en la `key` de
// la vista: así lo que se cargó (o falló) sin backend se vuelve a pedir al conectar.

export const INITIAL_HEALTH = { status: "checking", epoch: 0, fails: 0, info: null };

// Un fallo suelto con la app ya conectada no la da por caída: desmontar la vista tira lo
// que el usuario tuviera a medio rellenar.
const FAILS_TO_OFFLINE = 2;

// `info` es la respuesta de /api/health, o null si no contestó.
export function nextHealth(state, info) {
  if (info?.status === "ok") {
    return {
      status: "ok",
      epoch: state.status === "ok" ? state.epoch : state.epoch + 1,
      fails: 0,
      info,
    };
  }
  const fails = state.fails + 1;
  if (state.status === "ok" && fails < FAILS_TO_OFFLINE) return { ...state, fails };
  return { ...state, status: "offline", fails };
}

// Sin conexión se pregunta a menudo para entrar en cuanto conteste.
export function pollDelay(state) {
  return state.status === "ok" && state.fails === 0 ? 6000 : 1500;
}
