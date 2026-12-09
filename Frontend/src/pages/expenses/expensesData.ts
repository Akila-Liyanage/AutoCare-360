export interface ExpenseLedgerItem {
  id: string;
  date: string;
  year: string;
  vehicle: string;
  service: string;
  provider: string;
  category: string;
  invoice: string;
  payment: string;
  amount: number;
  source?: 'service_record' | 'manual';
  receiptUrl?: string;
  description?: string;
  notes?: string;
}

export interface SpendCategoryItem {
  category: string;
  amount: number;
  color: string;
  percentage?: number;
}
