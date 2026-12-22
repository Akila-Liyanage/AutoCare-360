import React from 'react';
import logoImg from '../../assets/auth/download (27) (1) 2.png';
import '../../styles/brand.css';

export type BrandLogoVariant = 'navbar' | 'sidebar' | 'compact' | 'auth' | 'footer';

export interface BrandLogoProps {
  variant?: BrandLogoVariant;
  subtitle?: string;
  showWordmark?: boolean;
  className?: string;
}

/**
 * Shared AutoCare 360 brand lockup.
 * Uses the original official AutoCare 360 logo asset without destructive editing,
 * framing the non-transparent emblem region cleanly so the logo renders at a crisp,
 * clearly visible proportional height across Owner, Garage, Admin, Auth, and Public views.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'navbar',
  subtitle,
  showWordmark = variant !== 'auth' && variant !== 'compact',
  className = '',
}) => {
  const isFooter = variant === 'footer';
  const isSidebar = variant === 'sidebar';

  const resolvedSubtitle =
    subtitle !== undefined
      ? subtitle
      : isSidebar
        ? 'Verified Garage Portal'
        : variant === 'navbar'
          ? 'Vehicle Passport'
          : isFooter
            ? 'Digital Vehicle Passport'
            : undefined;

  return (
    <span className={`ac-brand ac-brand--${variant} ${className}`.trim()}>
      <span className="ac-brand__emblem-frame">
        <img
          src={logoImg}
          alt="AutoCare 360"
          className="ac-brand__emblem-img"
          decoding="async"
        />
      </span>

      {showWordmark && (
        <span className="ac-brand__text">
          <span className="ac-brand__name">
            <span className="ac-brand__name-primary">AutoCare</span>
            <span className="ac-brand__name-accent">360</span>
          </span>
          {resolvedSubtitle && (
            <span className="ac-brand__subtitle">{resolvedSubtitle}</span>
          )}
        </span>
      )}
    </span>
  );
};

export default BrandLogo;
