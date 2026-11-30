import { IsBase64, IsIn, IsInt, IsOptional, Max, MaxLength, Min } from 'class-validator';

export class E2eFixtureDto {
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(200)
  studentCount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  organizerCount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  eventCapacity?: number;
}

export class E2eSessionDto {
  @IsIn(['first', 'second', 'student', 'organizer', 'admin'])
  user!: 'first' | 'second' | 'student' | 'organizer' | 'admin';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(199)
  studentIndex?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(49)
  organizerIndex?: number;
}

export class E2eImageUploadDto {
  @IsBase64()
  @MaxLength(512)
  imageBase64!: string;
}
