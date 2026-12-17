import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateEventNoticeDto } from '../src/events/event-notices/dto/create-event-notice.dto.js';

describe('CreateEventNoticeDto', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const notice = { title: 'Updated venue', body: 'Meet at the north entrance.' };
  const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: CreateEventNoticeDto });

  it('trims the title and body and preserves line breaks inside the body', async () => {
    await expect(validate({ title: ' Updated venue ', body: '\n Meet at the entrance.\nBring your ID. \n' }))
      .resolves.toEqual({ title: 'Updated venue', body: 'Meet at the entrance.\nBring your ID.' });
  });

  it('accepts the maximum title and body lengths after trimming', async () => {
    const title = 't'.repeat(120);
    const body = 'b'.repeat(5000);
    await expect(validate({ title: ` ${title} `, body: ` ${body} ` })).resolves.toEqual({ title, body });
  });

  it.each([
    { reason: 'a missing title', input: { body: notice.body } },
    { reason: 'a blank title', input: { ...notice, title: ' ' } },
    { reason: 'a blank body', input: { ...notice, body: ' \n\t ' } },
    { reason: 'a non-string body', input: { ...notice, body: 123 } },
    { reason: 'a title over 120 characters', input: { ...notice, title: 't'.repeat(121) } },
    { reason: 'a body over 5,000 characters', input: { ...notice, body: 'b'.repeat(5001) } },
    { reason: 'a null character in the body', input: { ...notice, body: 'Meet\0here' } },
    { reason: 'a client-supplied author', input: { ...notice, authorId: 'another-user' } },
  ])('rejects $reason', async ({ input }) => {
    await expect(validate(input)).rejects.toBeInstanceOf(BadRequestException);
  });
});
