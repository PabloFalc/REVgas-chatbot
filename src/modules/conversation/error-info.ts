import { RevgasError } from 'src/core/errors/revgas/revgas.errors';
import { WhatsappError } from 'src/core/errors/whatsapp/whatsapp.errors';
import { errorName } from 'src/utils/error-name';

export function errorInfo(error: unknown) {
  if (error instanceof WhatsappError) {
    return { kind: error.kind, status: error.status, code: error.code };
  }
  if (error instanceof RevgasError) return { kind: error.kind, status: error.status };
  return { kind: 'unexpected', name: errorName(error) };
}
