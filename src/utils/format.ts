export function formatInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return 'Not provided';
  }
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function formatRuntime(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) {
    return 'Not provided';
  }
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hrs}h ${mins}m`;
}

export function formatCertification(certification: string | null | undefined): string {
  const trimmed = certification?.trim();
  return trimmed ? trimmed : 'Unverified';
}

export function formatDistanceKm(distanceKm: number | null | undefined): string | null {
  if (
    distanceKm === null ||
    distanceKm === undefined ||
    !Number.isFinite(distanceKm) ||
    distanceKm < 0
  ) {
    return null;
  }
  return `${distanceKm.toFixed(1)} km`;
}
