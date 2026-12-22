import api from './api';

export interface BackendNotification {
  _id: string;
  userId: string;
  vehicleId?: {
    _id: string;
    registrationNumber: string;
    manufacturer: string;
    model: string;
  } | string | null;
  title: string;
  message: string;
  type: string;
  priority: 'low' | 'medium' | 'high';
  status: 'unread' | 'read';
  reminderDate?: string | null;
  dueDate?: string | null;
  source: 'manual' | 'service' | 'document' | 'system';
  relatedServiceRecordId?: string | null;
  relatedDocumentId?: string | null;
  relatedEntity?: {
    kind?: string;
    id?: string | null;
  } | null;
  metadata?: Record<string, unknown> | null;
  emailSentAt?: string | null;
  isDismissed: boolean;
  readAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationFilters {
  status?: string;
  priority?: string;
  type?: string;
  vehicleId?: string;
  includeDismissed?: boolean;
}

export interface CreateNotificationPayload {
  vehicleId?: string | null;
  title: string;
  message: string;
  type: string;
  priority?: 'low' | 'medium' | 'high';
  reminderDate?: string | null;
  dueDate?: string | null;
  relatedServiceRecordId?: string | null;
  relatedDocumentId?: string | null;
}

export interface GetNotificationsResponse {
  success: boolean;
  count: number;
  unreadCount?: number;
  data: {
    notifications: BackendNotification[];
  };
}

export interface GetNotificationResponse {
  success: boolean;
  data: {
    notification: BackendNotification;
  };
}

export interface NotificationMutationResponse {
  success: boolean;
  message: string;
  data: {
    notification: BackendNotification;
  };
}

export interface DeleteNotificationResponse {
  success: boolean;
  message: string;
}

export interface GetUnreadCountResponse {
  success: boolean;
  data: {
    unreadCount: number;
  };
}

export interface MarkAllReadResponse {
  success: boolean;
  message: string;
  data: {
    modifiedCount: number;
    unreadCount: number;
  };
}

export interface OwnerNotificationSettings {
  inAppNotifications: boolean;
  serviceReminders: boolean;
  documentExpiryAlerts: boolean;
  emailNotifications: boolean;
  serviceEmails: boolean;
  documentExpiryEmails: boolean;
  quotationEmails: boolean;
  transferEmails: boolean;
}

export interface NotificationSettingsResponse {
  success: boolean;
  message?: string;
  data: {
    settings: OwnerNotificationSettings;
  };
}

export interface NotificationDraftMetadata {
  recipient?: string;
  channels?: string;
  scheduledTime?: string;
  recurrence?: string;
}

export interface NotificationDraft {
  _id: string;
  userId: string;
  createdBy?: string;
  deliveryStatus: 'draft';
  vehicleId?: string | null;
  title: string;
  message: string;
  type: string;
  priority: 'low' | 'medium' | 'high';
  reminderDate?: string | null;
  dueDate?: string | null;
  draftMetadata?: NotificationDraftMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDraftPayload {
  vehicleId?: string | null;
  title?: string;
  message?: string;
  type?: string;
  priority?: 'low' | 'medium' | 'high';
  reminderDate?: string | null;
  dueDate?: string | null;
  recipient?: string;
  channels?: string;
  scheduledTime?: string;
  recurrence?: string;
}

export interface GetDraftsResponse {
  success: boolean;
  count: number;
  data: {
    drafts: NotificationDraft[];
  };
}

export interface DraftMutationResponse {
  success: boolean;
  message?: string;
  data: {
    draft: NotificationDraft;
  };
}

export const NOTIFICATIONS_UPDATED_EVENT = 'autocare:notifications-updated';

export const notifyUnreadCountUpdated = (unreadCount?: number): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(NOTIFICATIONS_UPDATED_EVENT, {
        detail: { unreadCount },
      })
    );
  }
};

export interface NotificationsWithMeta {
  notifications: BackendNotification[];
  count: number;
  unreadCount: number;
}

/**
 * Fetch notifications for current user along with global unreadCount
 * GET /api/notifications
 */
export const getNotificationsWithMeta = async (
  filters?: NotificationFilters
): Promise<NotificationsWithMeta> => {
  const response = await api.get<GetNotificationsResponse>('/notifications', {
    params: filters,
  });
  const notifications = response.data?.data?.notifications || [];
  const unreadCount =
    typeof response.data?.unreadCount === 'number'
      ? response.data.unreadCount
      : notifications.filter((n) => n.status === 'unread').length;
  return {
    notifications,
    count: typeof response.data?.count === 'number' ? response.data.count : notifications.length,
    unreadCount,
  };
};

/**
 * Fetch all notifications for current user with optional query filters
 * GET /api/notifications
 */
export const getNotifications = async (
  filters?: NotificationFilters
): Promise<BackendNotification[]> => {
  const result = await getNotificationsWithMeta(filters);
  return result.notifications;
};

/**
 * Fetch a single notification by ID
 * GET /api/notifications/:id
 */
export const getNotification = async (
  id: string
): Promise<BackendNotification> => {
  const response = await api.get<GetNotificationResponse>(`/notifications/${id}`);
  return response.data?.data?.notification;
};

/**
 * Create a new notification / reminder
 * POST /api/notifications
 */
export const createNotification = async (
  payload: CreateNotificationPayload
): Promise<BackendNotification> => {
  const response = await api.post<NotificationMutationResponse>(
    '/notifications',
    payload
  );
  return response.data?.data?.notification;
};

/**
 * Mark a notification as read
 * PATCH /api/notifications/:id/read
 */
export const markNotificationRead = async (
  id: string
): Promise<BackendNotification> => {
  const response = await api.patch<NotificationMutationResponse>(
    `/notifications/${id}/read`
  );
  return response.data?.data?.notification;
};

/**
 * Mark all unread notifications as read for current authenticated user
 * PATCH /api/notifications/mark-all-read
 */
export const markAllNotificationsRead = async (): Promise<MarkAllReadResponse> => {
  const response = await api.patch<MarkAllReadResponse>(
    '/notifications/mark-all-read'
  );
  return response.data;
};

/**
 * Mark a notification as unread
 * PATCH /api/notifications/:id/unread
 */
export const markNotificationUnread = async (
  id: string
): Promise<BackendNotification> => {
  const response = await api.patch<NotificationMutationResponse>(
    `/notifications/${id}/unread`
  );
  return response.data?.data?.notification;
};

/**
 * Dismiss a notification
 * PATCH /api/notifications/:id/dismiss
 */
export const dismissNotification = async (
  id: string
): Promise<BackendNotification> => {
  const response = await api.patch<NotificationMutationResponse>(
    `/notifications/${id}/dismiss`
  );
  return response.data?.data?.notification;
};

/**
 * Delete a manual notification
 * DELETE /api/notifications/:id
 */
export const deleteNotification = async (
  id: string
): Promise<DeleteNotificationResponse> => {
  const response = await api.delete<DeleteNotificationResponse>(
    `/notifications/${id}`
  );
  return response.data;
};

/**
 * Fetch count of active unread notifications
 * GET /api/notifications/unread-count
 */
export const getUnreadCount = async (): Promise<number> => {
  const response = await api.get<GetUnreadCountResponse>(
    '/notifications/unread-count'
  );
  return response.data?.data?.unreadCount || 0;
};

/**
 * Fetch current user's notification preferences
 * GET /api/notifications/settings
 */
export const getNotificationSettings = async (): Promise<OwnerNotificationSettings> => {
  const response = await api.get<NotificationSettingsResponse>('/notifications/settings');
  return response.data.data.settings;
};

/**
 * Update current user's notification preferences
 * PATCH /api/notifications/settings
 */
export const updateNotificationSettings = async (
  payload: Partial<OwnerNotificationSettings>
): Promise<OwnerNotificationSettings> => {
  const response = await api.patch<NotificationSettingsResponse>(
    '/notifications/settings',
    payload
  );
  return response.data.data.settings;
};

/**
 * Save a new notification draft
 * POST /api/notifications/drafts
 */
export const createNotificationDraft = async (
  payload: NotificationDraftPayload
): Promise<NotificationDraft> => {
  const response = await api.post<DraftMutationResponse>('/notifications/drafts', payload);
  return response.data.data.draft;
};

/**
 * List notification drafts created by current user
 * GET /api/notifications/drafts
 */
export const getNotificationDrafts = async (): Promise<NotificationDraft[]> => {
  const response = await api.get<GetDraftsResponse>('/notifications/drafts');
  return response.data?.data?.drafts || [];
};

/**
 * Fetch a single notification draft by ID
 * GET /api/notifications/drafts/:id
 */
export const getNotificationDraftById = async (id: string): Promise<NotificationDraft> => {
  const response = await api.get<DraftMutationResponse>(`/notifications/drafts/${id}`);
  return response.data.data.draft;
};

/**
 * Update an existing notification draft
 * PATCH /api/notifications/drafts/:id
 */
export const updateNotificationDraft = async (
  id: string,
  payload: NotificationDraftPayload
): Promise<NotificationDraft> => {
  const response = await api.patch<DraftMutationResponse>(`/notifications/drafts/${id}`, payload);
  return response.data.data.draft;
};

/**
 * Delete a notification draft
 * DELETE /api/notifications/drafts/:id
 */
export const deleteNotificationDraft = async (id: string): Promise<void> => {
  await api.delete(`/notifications/drafts/${id}`);
};

export default {
  getNotifications,
  getNotificationsWithMeta,
  getNotification,
  createNotification,
  markNotificationRead,
  markAllNotificationsRead,
  markNotificationUnread,
  dismissNotification,
  deleteNotification,
  getUnreadCount,
  getNotificationSettings,
  updateNotificationSettings,
  createNotificationDraft,
  getNotificationDrafts,
  getNotificationDraftById,
  updateNotificationDraft,
  deleteNotificationDraft,
  notifyUnreadCountUpdated,
};
