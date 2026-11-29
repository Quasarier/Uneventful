import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  ADMIN_ONLY_KEY,
  IS_OPTIONAL_AUTH_KEY,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from '../auth/auth.decorators';
import type { UserRole } from '../../generated/prisma/client';

export type RoutePermission =
  | 'PUBLIC'
  | 'OPTIONAL_AUTH'
  | 'AUTHENTICATED'
  | 'STUDENT'
  | 'STUDENT_ORGANIZER'
  | 'ORGANIZER_OR_ADMIN'
  | 'ADMIN';

type RouteHandler = (...args: never[]) => unknown;

export interface HttpRouteMetadata {
  key: string;
  controller: Type<unknown>;
  methodName: string;
  handler: RouteHandler;
  permission: RoutePermission;
  roles: UserRole[] | undefined;
  adminOnly: boolean;
}

const API_PREFIX = '/api/v1';

const requestVerbs = new Map<number, string>([
  [RequestMethod.GET, 'GET'],
  [RequestMethod.POST, 'POST'],
  [RequestMethod.PUT, 'PUT'],
  [RequestMethod.PATCH, 'PATCH'],
  [RequestMethod.DELETE, 'DELETE'],
  [RequestMethod.OPTIONS, 'OPTIONS'],
  [RequestMethod.HEAD, 'HEAD'],
  [RequestMethod.ALL, 'ALL'],
]);

function paths(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(paths);
  return typeof value === 'string' ? [value] : [''];
}

function joinPath(...segments: string[]): string {
  const joined = `/${segments.filter(Boolean).join('/')}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

function isDynamicModule(value: unknown): value is { module: Type<unknown> } {
  return typeof value === 'object' && value !== null && 'module' in value;
}

function collectControllers(root: Type<unknown>): Set<Type<unknown>> {
  const visited = new Set<Type<unknown>>();
  const controllers = new Set<Type<unknown>>();

  function visit(moduleType: Type<unknown>): void {
    if (visited.has(moduleType)) return;
    visited.add(moduleType);

    const moduleControllers =
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleType) as
        Type<unknown>[] | undefined) ?? [];
    for (const controller of moduleControllers) controllers.add(controller);

    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleType) as unknown[] | undefined) ?? [];
    for (const imported of imports) {
      if (typeof imported === 'function') {
        visit(imported as Type<unknown>);
      } else if (isDynamicModule(imported)) {
        visit(imported.module);
      }
    }
  }

  visit(root);
  return controllers;
}

function getPermission(
  controller: Type<unknown>,
  handler: RouteHandler,
): {
  permission: RoutePermission;
  roles: UserRole[] | undefined;
  adminOnly: boolean;
} {
  const metadataTargets = [handler, controller];
  const publicRoute = metadataTargets.some(
    (target) => Reflect.getMetadata(IS_PUBLIC_KEY, target) === true,
  );
  const optionalAuth = metadataTargets.some(
    (target) => Reflect.getMetadata(IS_OPTIONAL_AUTH_KEY, target) === true,
  );
  const adminOnly = metadataTargets.some(
    (target) => Reflect.getMetadata(ADMIN_ONLY_KEY, target) === true,
  );
  const roles = metadataTargets
    .map((target) => Reflect.getMetadata(ROLES_KEY, target) as UserRole[] | undefined)
    .find((value) => value !== undefined);

  if (publicRoute) return { permission: 'PUBLIC', roles, adminOnly };
  if (adminOnly) return { permission: 'ADMIN', roles, adminOnly };
  if (roles) {
    const normalized = [...roles].sort().join(',');
    if (normalized === 'STUDENT') return { permission: 'STUDENT', roles, adminOnly };
    if (normalized === 'ORGANIZER,STUDENT') {
      return { permission: 'STUDENT_ORGANIZER', roles, adminOnly };
    }
    if (normalized === 'ADMIN,ORGANIZER') {
      return { permission: 'ORGANIZER_OR_ADMIN', roles, adminOnly };
    }
    throw new Error(`Unsupported route role policy on ${controller.name}.`);
  }
  if (optionalAuth) return { permission: 'OPTIONAL_AUTH', roles, adminOnly };
  return { permission: 'AUTHENTICATED', roles, adminOnly };
}

export function collectHttpRoutes(root: Type<unknown>): HttpRouteMetadata[] {
  const routes: HttpRouteMetadata[] = [];

  for (const controller of collectControllers(root)) {
    const controllerPaths = paths(Reflect.getMetadata(PATH_METADATA, controller));
    const prototype = controller.prototype as object;
    for (const methodName of Object.getOwnPropertyNames(prototype)) {
      if (methodName === 'constructor') continue;
      const handler = Object.getOwnPropertyDescriptor(prototype, methodName)?.value;
      if (typeof handler !== 'function') continue;
      const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;
      if (requestMethod === undefined) continue;

      const methodPaths = paths(Reflect.getMetadata(PATH_METADATA, handler));
      const verb = requestVerbs.get(requestMethod) ?? 'ALL';
      const permission = getPermission(controller, handler);
      for (const controllerPath of controllerPaths) {
        for (const methodPath of methodPaths) {
          routes.push({
            key: `${verb} ${joinPath(API_PREFIX, controllerPath, methodPath)}`,
            controller,
            methodName,
            handler,
            ...permission,
          });
        }
      }
    }
  }

  const uniqueRoutes = new Map<string, HttpRouteMetadata>();
  for (const route of routes) {
    const existing = uniqueRoutes.get(route.key);
    if (existing && existing.handler !== route.handler) {
      throw new Error(`Duplicate Nest route metadata found for ${route.key}.`);
    }
    uniqueRoutes.set(route.key, route);
  }
  return [...uniqueRoutes.values()].sort((left, right) => left.key.localeCompare(right.key));
}
