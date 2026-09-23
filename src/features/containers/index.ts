/**
 * Public surface of the containers module: the router and its OpenAPI registration.
 *
 * Containers are the movable carriers — trays, reels, tubes, magazines, totes, boxes, pallets —
 * that travel through the storage grid the `facilities` module owns. A module of its own because
 * the grid is geography that cannot move while a carrier moves and keeps its identity, so it is
 * addressed by its own code rather than by walking down from a warehouse (see containers.routes.ts).
 *
 * Mounted on the customer AND vendor trees: a tray belongs to the org, not to a face of it.
 */
export { containersRoutes } from './containers.routes.js';
export { registerContainersDocs } from './containers.docs.js';
export type { Container, ContainerList } from './containers.types.js';
