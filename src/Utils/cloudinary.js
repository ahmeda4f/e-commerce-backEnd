import { v2 as cloudinary } from "cloudinary";

const cloudinaryConnection = () => {
  cloudinary.config({
    cloud_name: "",
    api_key: "",
    api_secret: "",
  });
  return cloudinary;
};

export default cloudinaryConnection;
