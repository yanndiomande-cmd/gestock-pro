import React from 'react';
import { PersonnelModule } from '../modules/PersonnelModule';
import { StaffInvite, UserProfile } from '../types';

interface PersonnelPageProps {
  profile: UserProfile;
  users: UserProfile[];
  invites: StaffInvite[];
  loading: boolean;
}

export const PersonnelPage: React.FC<PersonnelPageProps> = (props) => {
  return <PersonnelModule {...props} />;
};
