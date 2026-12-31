interface DocumentLink {
  name: string;
  href: string;
}

interface DocumentSection {
  id: string;
  title: string;
  links: DocumentLink[];
}

export const organizerDocuments: DocumentSection[] = [
  {
    id: "finance",
    title: "Finance",
    links: [
      {
        name: "Expense form",
        href: "https://docs.google.com/forms/d/e/1FAIpQLScW2YpMRpOe68ZPNtDXuO_gi8-YgIW40GOyF0z-K6NtVzQ8pA/viewform",
      },
      {
        name: "Expense tracker",
        href: "https://docs.google.com/spreadsheets/d/1qlwXH0IqG3Q9F4os5QjL3QKaTxQ7yqd78ZYcHZWHxMg/edit",
      },
      {
        name: "Receipts",
        href: "https://drive.google.com/drive/folders/1nHXmdrYhimFdiIdZ5iILk4LStx9_7yOz",
      },
    ],
  },
];
