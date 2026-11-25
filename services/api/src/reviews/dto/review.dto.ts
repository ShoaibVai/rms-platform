export type ReviewStatus = 'new' | 'replied' | 'recovered' | 'closed';

export interface CreateReviewDto {
  /** 1–5. */
  rating: number;
  comment?: string;
}

export interface UpdateReviewDto {
  status?: ReviewStatus;
  recovery_note?: string | null;
}
