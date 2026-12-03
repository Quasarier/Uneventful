import { expectedHttpPermissions } from '../security/permission-matrix';

const knownRoutes = new Set(Object.keys(expectedHttpPermissions));

export function normalizeRouteTemplate(method: string, route: unknown): string {
  if (typeof route !== 'string' || route.length > 200 || !knownRoutes.has(`${method} ${route}`)) {
    return '/unmatched';
  }
  return route;
}
