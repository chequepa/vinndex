/**
 * Corre una vez al arrancar el servidor.
 *
 * Node prueba las direcciones de un host de a una y le da 250 ms a cada
 * conexión antes de abandonarla (`autoSelectFamilyAttemptTimeout`). El
 * servidor está en Singapur y buena parte de las vinotecas aloja sus fotos
 * en Argentina: sólo el viaje de ida y vuelta ya ronda esos 250 ms. Cuando
 * la red estaba apenas más lenta el optimizador de fotos cortaba la conexión
 * antes de establecerla y devolvía 500 ("fetch failed · ETIMEDOUT" a los
 * ~265 ms). Con 2,5 s alcanza y sigue por debajo del tope de 7 s que el
 * optimizador de Next le pone a cada foto.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const net = await import("node:net");
  net.setDefaultAutoSelectFamilyAttemptTimeout?.(2500);
}
