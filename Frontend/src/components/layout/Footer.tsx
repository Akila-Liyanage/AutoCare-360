import React from 'react';
import { Link } from 'react-router-dom';
import { Mail, MapPin, Phone } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import logoImg from '../../assets/auth/download (27) (1) 2.png';

export const Footer: React.FC = () => {
  const { user } = useAuth();

  const brandHomePath =
    user?.role === 'admin'
      ? '/admin/dashboard'
      : user?.role === 'garage' && user.status === 'active'
        ? '/garage/dashboard'
        : '/';

  const platformLinks =
    user?.role === 'garage'
      ? user.status === 'active'
        ? [
            { label: 'Garage Dashboard', path: '/garage/dashboard' },
            { label: 'Customer Vehicles', path: '/garage/vehicles' },
            { label: 'Service Records', path: '/garage/service-records' },
            { label: 'Garage Documents', path: '/garage/documents' },
            { label: 'Garage Sharing', path: '/garage/sharing' },
          ]
        : user.status === 'pending'
          ? [
              { label: 'Home Overview', path: '/' },
              { label: 'Verification Status', path: '/garage/verification-pending' },
              { label: 'Buyer QR Verification', path: '/buyer-qr' },
            ]
          : [
              { label: 'Home Overview', path: '/' },
              { label: 'Buyer QR Verification', path: '/buyer-qr' },
            ]
      : user?.role === 'admin'
        ? [
            { label: 'Admin Dashboard', path: '/admin/dashboard' },
            { label: 'User Management', path: '/admin/users' },
            { label: 'Garage Verification', path: '/admin/garages' },
            { label: 'Admin Notifications', path: '/admin/notifications' },
          ]
        : [
            { label: 'Home Overview', path: '/' },
            { label: 'Vehicle Digital Passport', path: '/vehicles' },
            { label: 'Register Vehicle', path: '/vehicles/add' },
            { label: 'Buyer QR Verification', path: '/buyer-qr' },
          ];

  return (
    <footer className="autocare-footer-wrapper">
      <div className="autocare-footer-container">
        {/* Brand & Mission Column */}
        <div className="autocare-footer-brand-col">
          <Link to={brandHomePath} className="autocare-footer-logo-link">
            <img src={logoImg} alt="AutoCare 360" className="autocare-footer-logo" />
          </Link>
          <p className="autocare-footer-tagline">
            The Universal Digital Vehicle Maintenance Record Platform. Transforming fragmented paper invoices into verified, tamper-resistant digital vehicle passports.
          </p>
          {/* Green Security Indicator Pill */}
          <div className="autocare-footer-security-pill">
            <span className="autocare-footer-security-dot" />
            <span>System Operational • 100% Uptime • SSL 256-Bit Encrypted</span>
          </div>
        </div>

        {/* Column 1: Platform */}
        <div className="autocare-footer-col">
          <h4 className="autocare-footer-heading">Platform</h4>
          <ul className="autocare-footer-links">
            {platformLinks.map((item) => (
              <li key={item.path}>
                <Link to={item.path}>{item.label}</Link>
              </li>
            ))}
          </ul>
        </div>

        {/* Column 2: Capabilities (non-interactive informational list) */}
        <div className="autocare-footer-col">
          <h4 className="autocare-footer-heading">Platform Capabilities</h4>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              fontSize: '13.5px',
              color: 'rgba(255, 255, 255, 0.55)',
            }}
          >
            <li>Certified Audit History</li>
            <li>Smart Odometer Rollback Guard</li>
            <li>Dynamic QR Watermarking</li>
            <li>Owner Data Sovereignty</li>
            <li>KYC Garage Verification</li>
          </ul>
        </div>

        {/* Column 3: Contact Details */}
        <div className="autocare-footer-col">
          <h4 className="autocare-footer-heading">Contact Details</h4>
          <ul className="autocare-footer-contact-list">
            <li>
              <MapPin size={16} className="autocare-footer-contact-icon" />
              <span>AutoCare 360 HQ, Colombo, Sri Lanka</span>
            </li>
            <li>
              <Mail size={16} className="autocare-footer-contact-icon" />
              <span>support@autocare360.lk</span>
            </li>
            <li>
              <Phone size={16} className="autocare-footer-contact-icon" />
              <span>+94 (11) 234-5678</span>
            </li>
          </ul>
        </div>
      </div>

      {/* Bottom Sub-Footer Bar */}
      <div className="autocare-footer-bottom">
        <div className="autocare-footer-bottom-container">
          <p className="autocare-footer-copy">
            © 2026 AutoCare 360™. All rights reserved. Compliant with Sri Lanka Motor Traffic Digital Standards &amp; BRD v1.0.
          </p>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
