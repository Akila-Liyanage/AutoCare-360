import api from './api';

export interface Vehicle {
  _id: string;
  ownerId: string;
  registrationNumber: string;
  vin: string;
  engineNumber?: string;
  vehicleType: string;
  manufacturer: string;
  model: string;
  manufacturingYear: number;
  currentMileage: number;
  fuelType?: string;
  transmission?: string;
  color?: string;
  registrationJurisdiction?: string;
  insuranceExpiryDate?: string | null;
  insuranceCompany?: string;
  revenueLicenseExpiryDate?: string | null;
  emissionTestExpiryDate?: string | null;
  emissionTestCompany?: string;
  lastServiceDate?: string | null;
  nextServiceMileage?: number | null;
  imageUrl?: string;
  status: 'Active' | 'In Service' | 'Archived';
  createdAt: string;
  updatedAt: string;
}

export interface GetVehiclesResponse {
  success: boolean;
  count: number;
  data: {
    vehicles: Vehicle[];
  };
}

export interface CreateVehiclePayload {
  registrationNumber: string;
  vin: string;
  engineNumber?: string;
  vehicleType?: string;
  manufacturer: string;
  model: string;
  manufacturingYear: number;
  currentMileage: number;
  fuelType?: string;
  transmission?: string;
  color?: string;
  registrationJurisdiction?: string;
  insuranceExpiryDate?: string | null;
  insuranceCompany?: string;
  revenueLicenseExpiryDate?: string | null;
  emissionTestExpiryDate?: string | null;
  emissionTestCompany?: string;
  lastServiceDate?: string | null;
  nextServiceMileage?: number | null;
  imageUrl?: string;
  status?: 'Active' | 'In Service' | 'Archived';
}

export interface CreateVehicleResponse {
  success: boolean;
  message: string;
  data: {
    vehicle: Vehicle;
  };
}

export interface GetVehicleResponse {
  success: boolean;
  data: {
    vehicle: Vehicle;
  };
}

export interface HealthScoreData {
  vehicleId: string;
  registrationNumber: string;
  model: string;
  passportConfidence: number;
  passportConfidenceStatus: string;
  confidenceBreakdown: {
    identityScore: number;
    odometerScore: number;
    maintenanceScore: number;
    complianceScore: number;
    maxScorePerCategory: number;
  };
  trustScore: number;
  maxScore: number;
  ratingCategory: string;
  metrics: {
    totalServiceRecords: number;
    verifiedRecordsCount: number;
    selfReportedCount: number;
    currentMileage: number;
    mileageAnomalyDetected: boolean;
    serviceConsistency: string;
    serviceOverdue: boolean;
  };
  aiPrediction: {
    nextServiceRecommendedMileage: number;
    kmRemainingToService: number;
    recommendedWork: string;
    confidenceLevel: string;
  };
  auditChecks: Array<{
    name: string;
    passed: boolean;
    status: string;
    message: string;
  }>;
  generatedAt: string;
}

/**
 * Fetch all vehicles owned by the currently authenticated user
 * Uses existing Axios instance with automatic JWT Authorization header
 */
export const getMyVehicles = async (): Promise<Vehicle[]> => {
  const response = await api.get<GetVehiclesResponse>('/vehicles');
  return response.data?.data?.vehicles || [];
};

/**
 * Fetch a single vehicle passport by ID (owner tenant protected)
 * GET /api/vehicles/:id
 */
export const getVehicleById = async (id: string): Promise<Vehicle> => {
  const response = await api.get<GetVehicleResponse>(`/vehicles/${id}`);
  return response.data?.data?.vehicle;
};

/**
 * Register / Create a new Vehicle Digital Passport
 * Posts payload to POST /api/vehicles
 */
export const createVehicle = async (payload: CreateVehiclePayload): Promise<Vehicle> => {
  const response = await api.post<CreateVehicleResponse>('/vehicles', payload);
  return response.data?.data?.vehicle;
};

/**
 * Update vehicle passport details (owner tenant protected)
 * PATCH /api/vehicles/:id
 */
export const updateVehicle = async (
  id: string,
  payload: Partial<CreateVehiclePayload>
): Promise<Vehicle> => {
  const response = await api.patch<CreateVehicleResponse>(`/vehicles/${id}`, payload);
  return response.data?.data?.vehicle;
};

/**
 * Upload a vehicle photo or update vehicle image:
 * - uploadVehicleImage(file: File): Promise<string> -> POST /api/vehicles/upload-image
 * - uploadVehicleImage(id: string, file: File): Promise<Vehicle> -> POST /api/vehicles/:id/image
 */
export async function uploadVehicleImage(file: File): Promise<string>;
export async function uploadVehicleImage(id: string, file: File): Promise<Vehicle>;
export async function uploadVehicleImage(
  first: string | File,
  second?: File
): Promise<string | Vehicle> {
  if (typeof first === 'string' && second instanceof File) {
    const id = first;
    const file = second;
    const formData = new FormData();
    formData.append('image', file);

    const response = await api.post<CreateVehicleResponse>(`/vehicles/${id}/image`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });

    return response.data?.data?.vehicle;
  } else if (first instanceof File) {
    const file = first;
    const formData = new FormData();
    formData.append('image', file);

    const response = await api.post<{
      success: boolean;
      message: string;
      data: { imageUrl: string; filename: string };
    }>('/vehicles/upload-image', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });

    return response.data?.data?.imageUrl || '';
  }

  throw new Error('Invalid arguments provided to uploadVehicleImage.');
}

/**
 * Upload/update a photo for an existing vehicle
 * POST /api/vehicles/:id/image
 */
export const updateVehicleImage = async (id: string, file: File): Promise<string> => {
  const formData = new FormData();
  formData.append('image', file);

  const response = await api.post<{
    success: boolean;
    message: string;
    data: { imageUrl: string; vehicle: Vehicle };
  }>(`/vehicles/${id}/image`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });

  return response.data?.data?.imageUrl || '';
};

/**
 * Get AI Vehicle Health Assessment & Trust Score (BR-09, FR-10)
 * GET /api/vehicles/:id/health-score
 */
export const getVehicleHealthScore = async (id: string): Promise<HealthScoreData> => {
  const response = await api.get<{
    success: boolean;
    message: string;
    data: HealthScoreData;
  }>(`/vehicles/${id}/health-score`);
  return response.data?.data;
};

export interface PublicVehicleSearchVehicle {
  registrationNumber: string;
  manufacturer: string;
  model: string;
  manufacturingYear: number;
  vehicleType: string;
  fuelType?: string;
  transmission?: string;
  color?: string;
  status: string;
  imageUrl?: string;
  verificationStatus: string;
}

export interface PublicVehicleSearchResult {
  matched: boolean;
  vehicle: PublicVehicleSearchVehicle;
}

export const isValidVehicleSearchQuery = (rawValue: string): boolean => {
  const trimmed = rawValue.trim();
  if (trimmed.length < 2 || trimmed.length > 64) return false;
  if (!/^[A-Za-z0-9\s-]+$/.test(trimmed)) return false;
  const alphanumericCount = trimmed.replace(/[^A-Za-z0-9]/g, '').length;
  return alphanumericCount >= 2;
};

/**
 * Public-safe VIN / registration plate verification search (Home page)
 * GET /api/vehicles/public-search?query=...
 */
export const publicSearchVehicle = async (query: string): Promise<PublicVehicleSearchResult> => {
  const response = await api.get<{
    success: boolean;
    message: string;
    data: PublicVehicleSearchResult;
  }>(`/vehicles/public-search?query=${encodeURIComponent(query.trim())}`);
  return response.data.data;
};

export default {
  getMyVehicles,
  getVehicleById,
  createVehicle,
  updateVehicle,
  uploadVehicleImage,
  updateVehicleImage,
  getVehicleHealthScore,
  isValidVehicleSearchQuery,
  publicSearchVehicle,
};

