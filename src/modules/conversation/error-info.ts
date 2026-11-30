import { RevgasError } from 'src/core/erros/revgas/revgas.errors';
import { WhatsappError } from 'src/core/erros/whatsapp/whatsapp.errors';

export function errorInfo(error: unknown) {
  if (error instanceof WhatsappError) {
    return { kind: error.kind, status: error.status, code: error.code };
  }
  if (error instanceof RevgasError) return { kind: error.kind, status: error.status };
  return { kind: 'unexpected', name: error instanceof Error ? error.name : typeof error };
}
