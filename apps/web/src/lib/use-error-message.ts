import { useTranslation } from 'react-i18next';
import { ApiError } from './api.ts';

export function useErrorMessage() {
  const { t } = useTranslation('errors');
  return (error: unknown) => (error ? t(error instanceof ApiError ? error.code : 'INTERNAL_ERROR') : null);
}
