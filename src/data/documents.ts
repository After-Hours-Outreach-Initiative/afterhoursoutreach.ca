interface DocumentViewer {
  id: string;
  role: "volunteer" | "organizer";
}

interface DocumentLink {
  name: string;
  href: string;
  /** Account ids that see this link. Without it, every organizer does. */
  viewers?: string[];
}

interface DocumentSection {
  id: string;
  title: string;
  links: DocumentLink[];
}

// The accounts the Receipts folder is shared with in Google Drive.
const receiptViewers = [
  "wXvTXZXaOYAdOD9SlxZD1eoyNHNjEVmc",
  "srO40jD5Apjgf5rr1VyZdVV0Qh5hIWus",
];

const organizerDocuments: DocumentSection[] = [
  {
    id: "finance",
    title: "Finance",
    links: [
      {
        name: "Log an expense",
        href: "https://docs.google.com/forms/d/e/1FAIpQLScW2YpMRpOe68ZPNtDXuO_gi8-YgIW40GOyF0z-K6NtVzQ8pA/viewform",
      },
      {
        name: "View all expenses",
        href: "https://docs.google.com/spreadsheets/d/1qlwXH0IqG3Q9F4os5QjL3QKaTxQ7yqd78ZYcHZWHxMg/edit",
      },
      {
        name: "Receipts",
        viewers: receiptViewers,
        href: "https://drive.google.com/drive/folders/1nHXmdrYhimFdiIdZ5iILk4LStx9_7yOz",
      },
    ],
  },
];

export function documentsFor(viewer: DocumentViewer): DocumentSection[] {
  if (viewer.role !== "organizer") return [];
  return organizerDocuments.map((section) => ({
    ...section,
    links: section.links.filter(
      ({ viewers }) => !viewers || viewers.includes(viewer.id),
    ),
  }));
}
