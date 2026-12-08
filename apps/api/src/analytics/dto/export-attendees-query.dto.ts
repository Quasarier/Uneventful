import { IsIn, IsOptional } from 'class-validator';

export class ExportAttendeesQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  includeCancelled?: 'true' | 'false';
}
