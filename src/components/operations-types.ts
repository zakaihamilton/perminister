export interface OperationsQuery {
  organizationId?: string | string[];
  page?: string | string[];
  error?: string;
  notice?: string;
  pruned?: string;
  retired?: string;
  reason?: string;
}
