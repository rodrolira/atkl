// Infraestructura del worker de ATKL Radar en Railway (Infrastructure as Code).
//
// OJO, antes de aplicar:
//  - Railway NO lee este archivo en cada deploy: se aplica a mano desde radar/
//      npx railway config plan     (muestra qué cambiaría, sin tocar nada)
//      npx railway config apply    (pide confirmación)
//  - Describe el PROYECTO entero: un recurso que no esté acá se borra. Úsalo
//    sólo en un proyecto de Railway dedicado a Radar.
//  - Las variables (RADAR_*) se cargan en el panel: `managed: false` hace que
//    este archivo nunca las lea ni las escriba.
//  - "Serverless" (dormir sin tráfico) y la política de reinicio no existen en
//    IaC: se activan en el panel del servicio (ver docs/COMO-FUNCIONA.md §12).
import { defineRailway, github, project, service } from "railway/iac";

export default defineRailway(() => {
  const worker = service("radar-worker", {
    source: github("rodrolira/atkl", { branch: "master", rootDirectory: "radar" }),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    healthcheck: "/health",
    healthcheckTimeout: 30,
    replicas: 1, // un solo worker: la cola tiene decenas de jobs por semana
  });

  return project("atkl-radar", {
    variables: { managed: false },
    resources: [worker],
  });
});
