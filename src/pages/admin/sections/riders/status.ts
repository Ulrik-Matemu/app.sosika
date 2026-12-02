import type { Tone } from "../../../../components/admin/ui";

export interface RiderRow {
  uid: string;
  fullName?: string;
  phoneNumber?: string;
  verificationStatus?: string;
  isSuspended?: boolean;
  vehicleType?: string;
  submittedAt?: unknown;
  createdAt?: unknown;
  availabilityState?: string;
  onboardingStep?: string;
  profileCompletionPercent?: number;
}

export const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Signing up", tone: "neutral" },
  submitted: { label: "Waiting for review", tone: "warning" },
  needs_resubmission: { label: "Asked to resubmit", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

