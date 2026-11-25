export type GuestSegment = 'new' | 'regular' | 'lapsed' | 'vip';

export interface GuestListQueryDto {
  segment?: GuestSegment;
  limit?: number;
  cursor?: string;
}

export interface GuestUpdateDto {
  notes?: string | null;
  segment?: GuestSegment;
  consent_contact?: boolean;
}

export interface LoyaltyAdjustDto {
  delta: number;
  reason: string;
}
