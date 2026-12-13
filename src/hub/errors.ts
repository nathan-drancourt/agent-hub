import type { z } from 'zod';

/** Erreur d'API : statut HTTP et message français renvoyé tel quel dans `{ erreur }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const invalid = () => new ApiError(400, 'Requête invalide');

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const res = schema.safeParse(value);
  if (!res.success) throw invalid();
  return res.data;
}
