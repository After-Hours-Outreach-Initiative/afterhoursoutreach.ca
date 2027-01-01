export interface EventLimits {
  minMedicSpots: number;
  minNewVolunteerSpots: number;
  maxNewVolunteers: number;
}

export const defaultEventLimits: EventLimits = {
  minMedicSpots: 2,
  // Retired: organizers only set a maximum. Forms save 0 over older values.
  minNewVolunteerSpots: 0,
  maxNewVolunteers: 4,
};

export function minimumEventSpots(event: Partial<EventLimits>) {
  return Math.max(
    1,
    (event.minMedicSpots ?? defaultEventLimits.minMedicSpots) +
      (event.minNewVolunteerSpots ?? defaultEventLimits.minNewVolunteerSpots),
  );
}
