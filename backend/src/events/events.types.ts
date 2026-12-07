export type CreateEventInput = {
  ownerId: string;
  title: string;
  startTime: Date;
  endTime: Date;
  location?: string;
  meetingLink?: string | null;
  privateNote?: string;
};

export type UpdateEventInput = {
  title?: string;
  startTime?: Date;
  endTime?: Date;
  location?: string | null;
  meetingLink?: string | null;
  privateNote?: string | null;
};

export type EventSchedule = { startTime: Date; endTime: Date; scheduleVersion: number };
