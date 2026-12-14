import React from 'react';
import { FinancesModule } from '../modules/FinancesModule';
import {
  Category,
  FinanceEntry,
  LocationInfo,
  Product,
  Sale,
  UserProfile,
} from '../types';

interface FinancesPageProps {
  profile: UserProfile;
  finances: FinanceEntry[];
  sales: Sale[];
  products: Product[];
  categories: Category[];
  locations: LocationInfo[];
  loading: boolean;
}

export const FinancesPage: React.FC<FinancesPageProps> = (props) => {
  return <FinancesModule {...props} />;
};
