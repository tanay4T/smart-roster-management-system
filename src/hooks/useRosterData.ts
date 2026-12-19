import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { fetchActiveRosterSnapshot, fetchPreflight } from '../lib/roster-api';

export function useRosterData(month: string) {
  return useQuery({
    queryKey: ['roster-snapshot', month],
    queryFn: () => fetchActiveRosterSnapshot(month),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function usePreflightData(month: string) {
  return useQuery({
    queryKey: ['roster-preflight', month],
    queryFn: () => fetchPreflight(month),
    staleTime: 20_000,
  });
}
