import type { Request } from 'express';
import type { IocContainer, ServiceIdentifier } from 'tsoa';

type ControllerClass<T> = { prototype: T };

/**
 * Builds controllers with their dependencies. tsoa asks for a controller on every request;
 * a fresh instance is returned each time because tsoa controllers hold per-request state
 * (`setStatus`) and must never be shared between concurrent requests.
 */
export class ControllerContainer implements IocContainer {
  private readonly factories = new Map<unknown, () => unknown>();

  register<T>(controller: ControllerClass<T>, factory: () => T): this {
    this.factories.set(controller, factory);
    return this;
  }

  // The overloads mirror tsoa's IocContainer; controllers are built synchronously.
  get<T>(controller: ServiceIdentifier<T>): T;
  get<T>(controller: ServiceIdentifier<T>): Promise<T>;
  get<T>(controller: ServiceIdentifier<T>): T | Promise<T> {
    const factory = this.factories.get(controller);
    if (!factory) {
      throw new Error(`Controller not registered in the container: ${String(controller)}`);
    }
    return factory() as T;
  }
}

/** Referenced by the generated routes (`iocModule` in tsoa.json). `createApp` attaches the container. */
export const iocContainer = (request: unknown): IocContainer => {
  const { container } = request as Request;
  if (!container) throw new Error('No controller container attached to the request');
  return container;
};
