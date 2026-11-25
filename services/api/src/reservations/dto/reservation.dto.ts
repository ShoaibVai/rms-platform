export type ReservationSource = 'qr' | 'phone' | 'whatsapp' | 'walk_in';
export type ReservationStatus = 'pending' | 'confirmed' | 'seated' | 'no_show' | 'cancelled';

export interface CreateReservationDto {
  guest_id?: string;
  table_id?: string;
  party_size: number;
  slot: string;
  source?: ReservationSource;
}

export interface UpdateReservationDto {
  table_id?: string;
  party_size?: number;
  slot?: string;
  status?: ReservationStatus;
}

export interface ReservationListQueryDto {
  date?: string;
}
