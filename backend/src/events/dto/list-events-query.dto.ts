import { IsISO8601, Matches } from 'class-validator';
import { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { TIMESTAMP_WITH_OFFSET } from '../../common/iso-timestamp.js';

export class ListEventsQueryDto extends CursorPaginationQueryDto {
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(TIMESTAMP_WITH_OFFSET, { message: 'from must include a time and Z or a UTC offset' })
  from!: string;

  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(TIMESTAMP_WITH_OFFSET, { message: 'to must include a time and Z or a UTC offset' })
  to!: string;
}
