interface DocumentLink {
  name: string;
  detail: string;
  action: string;
  href: string;
}

interface DocumentSection {
  id: string;
  title: string;
  description?: string;
  links: DocumentLink[];
}

export const organizerDocuments: DocumentSection[] = [
  {
    id: "finance",
    title: "Finance",
    description:
      "Only organizers see this section. Sign in to Google with your AHOI email. Some items have limited access.",
    links: [
      {
        name: "Expense form",
        detail:
          "Log something bought for AHOI. Have a photo or PDF of the receipt ready.",
        action: "Open form",
        href: "https://docs.google.com/forms/d/e/1FAIpQLScW2YpMRpOe68ZPNtDXuO_gi8-YgIW40GOyF0z-K6NtVzQ8pA/viewform",
      },
      {
        name: "Expense tracker",
        detail: "Expenses, the bank balance, and monthly spending.",
        action: "Open tracker",
        href: "https://docs.google.com/spreadsheets/d/1qlwXH0IqG3Q9F4os5QjL3QKaTxQ7yqd78ZYcHZWHxMg/edit",
      },
      {
        name: "Receipts",
        detail: "Receipts sent through the expense form.",
        action: "Open folder",
        href: "https://drive.google.com/drive/folders/1nHXmdrYhimFdiIdZ5iILk4LStx9_7yOz",
      },
    ],
  },
];
