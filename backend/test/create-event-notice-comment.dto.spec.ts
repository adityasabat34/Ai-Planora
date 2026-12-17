import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateEventNoticeCommentDto } from '../src/events/event-notices/comments/dto/create-event-notice-comment.dto.js';

describe('CreateEventNoticeCommentDto', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: CreateEventNoticeCommentDto });

  it('trims outer whitespace and preserves line breaks inside the comment', async () => {
    await expect(validate({ body: '  Thanks for organizing!\nSee you next time. \n' }))
      .resolves.toEqual({ body: 'Thanks for organizing!\nSee you next time.' });
  });

  it('accepts 2,000 characters after trimming', async () => {
    const body = 'a'.repeat(2000);
    await expect(validate({ body: ` ${body} ` })).resolves.toEqual({ body });
  });

  it.each([
    { reason: 'an omitted body', input: {} },
    { reason: 'a blank body', input: { body: ' \n\t ' } },
    { reason: 'a non-string body', input: { body: 123 } },
    { reason: 'a body over 2,000 characters', input: { body: 'a'.repeat(2001) } },
    { reason: 'a null character', input: { body: 'Thanks\0!' } },
    { reason: 'a client-supplied author', input: { body: 'Thanks!', authorId: 'another-user' } },
  ])('rejects $reason', async ({ input }) => {
    await expect(validate(input)).rejects.toBeInstanceOf(BadRequestException);
  });
});
